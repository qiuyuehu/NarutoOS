package fixture
{
    import flash.events.EventDispatcher;

    public final class AutoBattleModel extends EventDispatcher
    {
        public var isFighting:Boolean;

        public function update(key:String):void
        {
            isFighting = key == "start";
            dispatchEvent(new AutoBattleModelEvent(key));
        }
    }
}
