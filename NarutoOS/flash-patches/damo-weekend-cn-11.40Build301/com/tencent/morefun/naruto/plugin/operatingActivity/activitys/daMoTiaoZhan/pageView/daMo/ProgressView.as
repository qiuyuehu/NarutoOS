package com.tencent.morefun.naruto.plugin.operatingActivity.activitys.daMoTiaoZhan.pageView.daMo
{
   import flash.display.DisplayObject;
   import flash.display.MovieClip;
   import flash.events.Event;
   import flash.geom.Point;
   import plugin.operatingActivity.daMoTiaoZhan.MovePointEffUI;
   import plugin.operatingActivity.daMoTiaoZhan.MovePointUI;

   public class ProgressView
   {

      private var _ui:MovieClip;

      private var onEnd:Function;

      private var _enterCount:int = 0;

      private var _shiftCount:int = 0;

      private var _movePointArr:Array = [];

      private var _maxCount:int = 2147483647;

      private var _speed:Number = 160;

      private var _time:Number = 0;

      private var _conf:Array = [40,30,20,15,10,8];

      private var _curWidth:Array;

      private var _isStop:Boolean;

      public function ProgressView(param1:MovieClip, param2:Function)
      {
         super();
         this._ui = param1;
         this.onEnd = param2;
      }

      public function dispose() : void
      {
         this._movePointArr = null;
         this._ui = null;
         this.onEnd = null;
         this._conf = null;
         this._curWidth = null;
      }

      public function reset() : void
      {
         var _loc1_:MovieClip = null;
         this._enterCount = 0;
         this._shiftCount = 0;
         this._isStop = false;
         while(this._movePointArr.length > 0)
         {
            _loc1_ = this._movePointArr.shift();
            if(Boolean(_loc1_) && Boolean(_loc1_.parent))
            {
               _loc1_.parent.removeChild(_loc1_);
               _loc1_ = null;
            }
         }
         this._curWidth = this._conf.concat();
         this._ui["mc_perfect"].width = this._curWidth[0];
      }

      public function shift() : void
      {
         var _loc1_:MovieClip = this._movePointArr.shift();
         if(Boolean(_loc1_) && Boolean(_loc1_.parent))
         {
            _loc1_.parent.removeChild(_loc1_);
            _loc1_ = null;
         }
         ++this._shiftCount;
         if(this._shiftCount == this._maxCount && this.onEnd != null)
         {
            this.onEnd();
         }
      }

      public function getScore() : int
      {
         var _loc2_:Number = NaN;
         var _loc1_:MovePointUI = this._movePointArr[0];
         if(_loc1_ == null)
         {
            return -1;
         }
         if(this.isPerfect())
         {
            return 100;
         }
         _loc2_ = Point.distance(new Point(_loc1_.x,_loc1_.y),new Point(this._ui["point_meddle"].x,this._ui["point_meddle"].y));
         return (275 - _loc2_) / 275 * 100;
      }

      public function isPerfect() : Boolean
      {
         var _loc1_:MovePointUI = this._movePointArr[0];
         if(_loc1_ == null)
         {
            return false;
         }
         var _loc2_:Number = this._ui["mc_perfect"].x - this._ui["mc_perfect"].width / 2;
         var _loc3_:Number = this._ui["mc_perfect"].x + this._ui["mc_perfect"].width / 2;
         return _loc1_.x >= _loc2_ && _loc1_.x <= _loc3_;
      }

      public function render(param1:Number, param2:Number, param3:Number, assist:Boolean = false) : void
      {
         if(this._isStop)
         {
            return;
         }
         var _loc4_:Number = this._speed * (param2 / 1000);
         this._time = param3;
         this.checkEnter();
         if(assist && this.moveToPerfect())
         {
            return;
         }
         this.move(_loc4_);
      }

      private function moveToPerfect() : Boolean
      {
         var point:MovePointUI = this._movePointArr[0];
         if(point == null)
         {
            return false;
         }
         var perfect:DisplayObject = this._ui["mc_perfect"];
         if(point.x > perfect.x + perfect.width / 2)
         {
            return false;
         }
         point.x = Math.max(point.x,perfect.x - perfect.width / 2);
         return true;
      }

      private function move(param1:Number) : void
      {
         var _loc2_:Boolean = false;
         var _loc3_:int = 0;
         while(_loc3_ < this._movePointArr.length)
         {
            this._movePointArr[_loc3_].x += param1;
            if(this._movePointArr[_loc3_].x > this._ui.point7.x)
            {
               _loc2_ = true;
            }
            _loc3_++;
         }
         if(_loc2_)
         {
            this.shift();
         }
      }

      private function checkEnter() : void
      {
         var _loc1_:MovePointUI = null;
         if(this._enterCount >= this._maxCount)
         {
            return;
         }
         if(this._movePointArr.length == 0)
         {
            _loc1_ = new MovePointUI();
            this._movePointArr.push(_loc1_);
            _loc1_.y = 65;
            _loc1_.x = this._ui.point0.x;
            this._ui.addChild(_loc1_);
            ++this._enterCount;
         }
      }

      public function stop() : void
      {
         this._isStop = true;
      }

      public function playEff() : void
      {
         var eff:MovePointEffUI = null;
         var onPlayEnd:Function = null;
         if(this._movePointArr[0])
         {
            onPlayEnd = function(param1:Event):void
            {
               if(eff)
               {
                  eff.removeEventListener("PLAY_END",onPlayEnd);
                  eff.stop();
                  if(eff.parent)
                  {
                     eff.parent.removeChild(eff);
                  }
               }
               eff = null;
            };
            eff = new MovePointEffUI();
            eff.x = this._movePointArr[0].x;
            eff.y = this._movePointArr[0].y;
            this._ui.addChild(eff);
            eff.addEventListener("PLAY_END",onPlayEnd);
         }
      }

      public function small() : void
      {
         if(this._curWidth.length > 0)
         {
            this._curWidth.shift();
            this._ui["mc_perfect"].width = this._curWidth[0];
         }
      }
   }
}
